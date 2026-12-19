// The decision scorer (decide.ts): each question narrowed to what it judges (a person's plate with only their plate needs there, a
// plate need at each meal it holds at, range needs and variety on the window of days), each group in as few calls as the question
// cap allows, the household's bars deciding what passes, short reasons from one text call for the failing items only (passing ones
// none), a missing decision model said plainly, and the scorer the one the tier table or PLANNER_SCORER picks.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { sdkDecide, type Decide, type DecideRequest, type DecisionAnswer } from "../model";
import { fakeModel } from "./fakeModel.fixture";
import { ASKED_PREFIX, decisionItems, MAX_QUESTIONS, scoresOf, windowText } from "./decide";
import { DEFAULT_BARS } from "./types";
import { failing } from "./score";
import { SCORER, scorerOf } from "./tiers";
import type { Household, PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const need = (id: string, text: string, scope = "plate") => ({ id, text, meals: [], hard: false, scope, said: { quote: text } });
const person = (id: string, name: string, needs: object[]) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [] });
const HOME = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], needs: [need("veg", "vegetarian"), need("rice", "rice about once a week", "range")], presence: { usuallyHome: true }, said: [] },
    person("asha", "Asha", [need("a-oil", "low oil")]), person("ravi", "Ravi", []), person("mira", "Mira", [need("m-soft", "soft food")]),
  ],
  routine: { meals: [{ name: "Lunch", usual: "roti and a sabzi" }, { name: "Dinner", usual: "rice and dal" }],
    where: [{ who: "mira", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "out" }],
    cooks: [{ cook: "Asha", days: "every day", meals: ["Lunch", "Dinner"], time: "an hour" }], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const ALL = ["asha", "ravi", "mira"];
const meal = (date: string, m: string, dishes: string[], who: string[]): PlannedMeal & { id: string } =>
  ({ id: `${date}|${m}`, date, meal: m, status: "cook", dishes, plates: who.map((w) => ({ who: w, dishes })), cook: "Asha" });
const day = (date: string) => [meal(date, "Lunch", ["Phulka", "Bhindi sabzi"], ["asha", "ravi"]), meal(date, "Dinner", ["Rice", "Moong dal"], ALL)];
const REPLY = { message: "", question: "" };

/** A fake decision model: every score question at `level(instructions)` (3.5 unless said), every yes-or-no at 0.9. */
function fakeDecider(level: (instructions: string) => number = () => 3.5): Decide & { calls: DecideRequest[] } {
  const calls: DecideRequest[] = [];
  const decide = (async (req: DecideRequest) => {
    calls.push(req);
    const answers: Record<string, DecisionAnswer> = Object.fromEntries(Object.entries(req.questions).map(([name, q]) => [name,
      q.type === "noul" ? { type: "noul", noul: 0.9 } : { type: "score", score: level(q.instructions), probabilities: {}, confidence: 0.8 }] as const));
    return { ok: true, answers, model: "fake-decider" };
  }) as Decide & { calls: DecideRequest[] };
  decide.calls = calls;
  return decide;
}

async function home(model: ReturnType<typeof fakeModel>, decide?: Decide, scorer: "llm" | "decide" = "decide", bars?: object) {
  const k = await boot({ model, now: NOW, ...(decide ? { decide } : {}), scorer });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: { ...HOME, bars: { ...s.household.bars, ...bars } } as never }, "test");
  return k;
}

describe("the decision scorer", () => {
  it("narrows each question: a plate with only its person's plate needs there, a plate need per meal, range needs and variety on the window", async () => {
    const decide = fakeDecider();
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], reply: [REPLY] });
    const k = await home(model, decide);
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(r.ok).not.toBe(false);
    expect(model.purposes()).toEqual(["plan"]);
    // One call for the meal, one for the range.
    expect(decide.calls).toHaveLength(2);
    const [meals, range] = decide.calls.map((c) => Object.values(c.questions));
    // 2 plates at lunch (Mira is out), 3 at dinner, Asha's one session; vegetarian at both meals, low oil at both, soft food at dinner.
    expect(meals.filter((x) => x.type === "score")).toHaveLength(6);
    expect(meals.filter((x) => x.type === "noul")).toHaveLength(5);
    expect(meals[0].instructions).toBe("Asha's plate at Thu 2026-12-03 Lunch: Phulka, Bhindi sabzi. What this family generally eats at Lunch: roti and a sabzi. Their needs here: vegetarian; low oil. Is this the kind of food this family eats, and how well does this plate fit them?");
    // Every state carries the family's usual food: the slots' usual words and the range needs.
    for (const c of decide.calls) expect(c.state).toContain("The family's usual food (what they normally eat and expect to repeat):\n- Lunch: roti and a sabzi\n- Dinner: rice and dal\n- rice about once a week");
    expect(meals.find((x) => x.instructions.startsWith("Ravi's plate at Thu 2026-12-03 Lunch"))!.instructions).toContain("Their needs here: vegetarian.");
    expect(meals.filter((x) => x.instructions.includes("soft food"))).toHaveLength(2);
    // The range need is never on a plate; it and variety are asked on the window.
    expect(meals.some((x) => x.instructions.includes("rice about once a week"))).toBe(false);
    expect(range.map((x) => x.type)).toEqual(["score", "noul"]);
    expect(range[1].instructions).toContain("rice about once a week");
    expect(decide.calls[0].state).not.toContain("Planned days:");
    expect(decide.calls[1].state).toContain("Planned days:\nThu 2026-12-03 Lunch: Phulka, Bhindi sabzi");
    expect(decide.calls[0].task).toBe("plan");
    const kept = k.rows("slot_days").map((x) => JSON.parse(x.scores));
    expect(kept[1].plates.map((p: { who: string; score: number }) => [p.who, p.score])).toEqual([["asha", 8.8], ["ravi", 8.8], ["mira", 8.8]]);
  });

  it("a need about a dish is asked only where that dish is on the person's plate", async () => {
    const decide = fakeDecider();
    const ghee = { ...need("r-ghee", "when there is roti or phulka, add ghee to hers"), when: ["roti", "phulka"] };
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], reply: [REPLY] });
    const k = await boot({ model, now: NOW, decide, scorer: "decide" });
    const s = k.planner.week.households.load();
    const tree = HOME.tree.map((n) => (n.id === "ravi" ? { ...n, needs: [ghee] } : n));
    k.planner.week.households.save({ ...s, household: { ...HOME, tree, bars: s.household.bars } as never }, "test");
    await k.op("plan", { from: "2026-12-03", days: 1 });
    const asked = Object.values(decide.calls[0].questions).filter((q) => q.instructions.includes("add ghee to hers"));
    // Ravi has Phulka at lunch (his plate and its need question); dinner is rice and dal: the need is not asked there.
    expect(asked.map((q) => q.instructions.slice(0, 40))).toEqual(["Ravi's plate at Thu 2026-12-03 Lunch: Ph", "At Thu 2026-12-03 Lunch, the plates: Rav"]);
  });

  it("the window shows the last days of history and the planned days, with weekdays", () => {
    const old = meal("2026-11-20", "Lunch", ["Rajma"], ["asha"]), recent = meal("2026-11-30", "Dinner", ["Chole"], ["asha"]);
    const text = windowText({ plan: day("2026-12-03"), history: [old, recent] });
    expect(text).toContain("Mon 2026-11-30 Dinner: Chole");
    expect(text).not.toContain("Rajma");
  });

  it("a failing plate gets its reasons from one text call (passing plates none), and the revise works from them", async () => {
    // Bhindi sabzi fried in oil breaks Asha's low oil need on the first lunch; the revised lunch passes.
    const decide = fakeDecider((t) => (t.startsWith("Asha's plate") && t.includes("Bhindi fry") ? 0.4 : 3.5));
    const fried = [meal("2026-12-03", "Lunch", ["Phulka", "Bhindi fry"], ["asha", "ravi"]), day("2026-12-03")[1]];
    const model = fakeModel({
      plan: [{ meals: fried }], revise: [{ meals: [day("2026-12-03")[0]] }], reply: [REPLY],
      reasons: [(req: { user: string }) => ({ items: [{ name: /- (plate_\d+): Asha's plate/.exec(req.user)![1], why: "Bhindi fry is deep fried; Asha eats low oil: a dry bhindi sabzi fits", meals: ["2026-12-03 Lunch"] }] })],
    });
    const k = await home(model, decide);
    await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(model.purposes()).toEqual(["plan", "reasons", "revise"]);
    const reasons = model.calls[1];
    expect(reasons.tier).toBe("fast");
    const failed = reasons.user.split("Failed items")[1];
    expect(failed.match(/^- /gm)).toHaveLength(1);
    expect(failed).toContain("Asha's plate at Thu 2026-12-03 Lunch: Phulka, Bhindi fry (rated \"breaks a need of theirs, or is not a meal for them\")");
    expect(model.calls[2].user).toContain("Bhindi fry is deep fried; Asha eats low oil");
    // Two rounds of a meal call and a range call; the second scores only the changed lunch's plates.
    expect(decide.calls).toHaveLength(4);
    expect(Object.values(decide.calls[2].questions).filter((q) => q.instructions.includes("'s plate at"))).toHaveLength(2);
    expect(k.planner.week.plans.list("2026-12-03", "2026-12-03").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Phulka", "Bhindi sabzi"]);
  });

  it("the household's bars decide what passes: a stricter plate bar fails a plate the default passes", async () => {
    const level = () => 2.5;
    const loose = fakeModel({ plan: [{ meals: day("2026-12-03") }], reply: [REPLY] });
    await (await home(loose, fakeDecider(level))).op("plan", { from: "2026-12-03", days: 1 });
    expect(loose.purposes()).toEqual(["plan"]);
    const strict = fakeModel({ plan: [{ meals: day("2026-12-03") }], reasons: [{ items: [] }], revise: [{ meals: [] }], reply: [REPLY] });
    await (await home(strict, fakeDecider(level), "decide", { plate: 3 })).op("plan", { from: "2026-12-03", days: 1 });
    expect(strict.purposes()[1]).toBe("reasons");
    expect(strict.calls[1].user.split("Failed items")[1].match(/'s plate at/g)).toHaveLength(5);
  });

  it(`a range of more than ${MAX_QUESTIONS} questions goes in the fewest calls, in parallel`, async () => {
    const decide = fakeDecider();
    const model = fakeModel({ plan: [{ meals: [...day("2026-12-03"), ...day("2026-12-04"), ...day("2026-12-05")] }], reply: [REPLY] });
    const k = await home(model, decide);
    await k.op("plan", { from: "2026-12-03", days: 3 });
    const meal = decide.calls.filter((c) => !c.state.includes("Planned days:")).map((c) => Object.keys(c.questions).length);
    const total = meal.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(MAX_QUESTIONS);
    expect(meal).toHaveLength(Math.ceil(total / MAX_QUESTIONS));
    expect(meal.slice(0, -1).every((n) => n === MAX_QUESTIONS)).toBe(true);
    expect(decide.calls.filter((c) => c.state.includes("Planned days:"))).toHaveLength(1);
  });

  it("no decision model is said plainly: the plan is not scored by the LLM instead", async () => {
    const off: Decide = async () => ({ ok: false, code: "unavailable", message: "The decision model is off." });
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], score: [{}], reply: [REPLY] });
    const k = await home(model, off);
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(model.purposes()).toEqual(["plan"]);
    expect(JSON.stringify(r)).toContain("unavailable");
  });

  it("the switch: the tier table's scorer unless PLANNER_SCORER names one; the LLM's when asked", async () => {
    expect(scorerOf(undefined)).toBe(SCORER);
    expect(scorerOf("decide")).toBe("decide");
    expect(scorerOf("llm")).toBe("llm");
    expect(scorerOf("other")).toBe(SCORER);
    const decide = fakeDecider();
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], score: [{ meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] }], reply: [REPLY] });
    const k = await home(model, decide, "llm");
    await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(model.purposes()).toEqual(["plan", "score"]);
    expect(decide.calls).toHaveLength(0);
  });

  it("the SDK's decide: absent on an older Flock is unavailable; present, it is sent the state, questions and task only", async () => {
    const req: DecideRequest = { state: "s", questions: { q: { type: "noul", instructions: "ok?" } }, task: "plan", purpose: "score" };
    expect(await sdkDecide({ model: { json: () => null } })(req)).toMatchObject({ ok: false, code: "unavailable" });
    let sent: unknown;
    const r = await sdkDecide({ model: { decide: async (x: unknown) => { sent = x; return { ok: true, answers: {}, model: "m" }; } } })(req);
    expect(r.ok).toBe(true);
    expect(sent).toEqual({ state: "s", questions: req.questions, task: "plan" });
  });
});

describe("what the family asked for at a meal", () => {
  it("is in every plate question of that meal, and only that meal", () => {
    const plan = [meal("2026-12-05", "Dinner", ["Ragi dosa"], ["asha", "ravi"]), meal("2026-12-06", "Dinner", ["Rice", "Moong dal"], ["asha", "ravi"])];
    const items = decisionItems({ household: HOME as unknown as Household, plan, history: [], toScore: plan, changeable: [], findings: [],
      wants: { "2026-12-05 Dinner": "just ragi dosa for Asha, nothing extra" } });
    const plates = items.filter((it) => it.kind === "plate");
    const asked = (date: string) => plates.filter((it) => it.meals[0].startsWith(date)).map((it) => it.question.instructions?.includes("just ragi dosa for Asha"));
    expect(asked("2026-12-05")).toEqual([true, true]);
    expect(asked("2026-12-06")).toEqual([false, false]);
  });

  // Live 8 Dec: "change Thursday's dinner to something with paneer" came back khichdi, said as updated.
  it("is a check of its own for that meal: not given, the meal fails and the revise round may change it; given, it passes", () => {
    const plan = [meal("2026-12-10", "Dinner", ["Moong dal khichdi", "Curd"], ALL), meal("2026-12-11", "Dinner", ["Rice", "Moong dal"], ALL)];
    const h = HOME as unknown as Household;
    const items = decisionItems({ household: h, plan, history: [], toScore: plan, changeable: [], findings: [], wants: { "2026-12-10 Dinner": "something with paneer" } });
    const checks = items.filter((it) => it.ref.startsWith(ASKED_PREFIX));
    expect(checks.map((it) => [it.ref, it.meals, it.question.type])).toEqual([[`${ASKED_PREFIX}2026-12-10 Dinner`, ["2026-12-10 Dinner"], "noul"]]);
    expect(checks[0].question.instructions).toContain("something with paneer");
    expect(checks[0].question.instructions).toContain("Moong dal khichdi");
    const scored = (yes: number) => scoresOf(h, items, new Map(items.map((it) => [it.name, it === checks[0] ? yes : it.question.type === "noul" ? 0.9 : 3.5])), DEFAULT_BARS, new Map());
    const missed = scored(0.1);
    expect(missed.needs.find((n) => n.id === checks[0].ref)).toMatchObject({ met: false, meals: ["2026-12-10 Dinner"] });
    expect([...failing(missed).keys()]).toEqual(["2026-12-10 Dinner"]);
    const given = scored(0.95);
    expect(given.needs.find((n) => n.id === checks[0].ref)).toMatchObject({ met: true, meals: [] });
    expect(failing(given).size).toBe(0);
  });
});

describe("tracked plates carry their numbers", () => {
  const book: Record<string, { unit: string; per: object; from: string }> = {
    phulka: { unit: "piece", per: { kcal: 100, protein_g: 3, carbs_g: 18, fat_g: 1, fibre_g: 2 }, from: "model" },
    "bhindi sabzi": { unit: "katori", per: { kcal: 80, protein_g: 2, carbs_g: 8, fat_g: 4, fibre_g: 3 }, from: "model" },
  };
  const numbersOf = (d: string) => (book[d.toLowerCase()] ?? null) as never;
  const ashaPortions = ["Phulka", "Bhindi sabzi", "Mystery curry"].map((dish) => ({ dish, count: 1, by: "model" }));
  // Tracking is the family's switch (owner, 16 Dec): `nutrition` goes on the household node; the rest on Asha.
  const withAsha = ({ nutrition, ...extra }: { nutrition?: { on: boolean } } & object): Household => ({ ...HOME, tree: HOME.tree.map((n) => (n.id === "asha" ? { ...n, portions: ashaPortions, ...extra }
    : n.kind === "household" && nutrition ? { ...n, nutrition } : n)) }) as never;
  const input = (h: Household, withNumbers: boolean, toScore = [meal("2026-12-03", "Lunch", ["Phulka", "Bhindi sabzi"], ["asha", "ravi"])]) =>
    ({ household: h, plan: toScore, history: [], toScore, changeable: [], findings: [], ...(withNumbers ? { numbersOf } : {}) }) as never;
  const plateOf = (items: ReturnType<typeof decisionItems>, ref: string) => items.find((x) => x.kind === "plate" && x.ref === ref)!;
  const targets = [
    { id: "t1", nutrient: "protein_g", min: 60, said: { quote: "at least 60 g protein" } },
    { id: "t2", nutrient: "carbs_g", max: 150, said: { quote: "carbs under 150" } },
  ];

  it("with tracking on, a plate question carries numbers and the targets its person stated; a person with no portions or targets shows none", () => {
    const items = decisionItems(input(withAsha({ nutrition: { on: true }, targets }), true));
    const q = plateOf(items, "asha");
    expect(q.text).toBe("Asha's plate at Thu 2026-12-03 Lunch: Phulka, Bhindi sabzi (≈ 180 kcal · 5 g protein · 26 g carbs · 5 g fat · 5 g fibre)");
    expect((q.question as { instructions: string }).instructions).toContain("Their nutrition targets: at least 60 g protein; at most 150 g carbs.");
    expect(plateOf(items, "ravi").text).not.toContain("≈");
    // Owner, 20 Dec: code finds, the scorer decides: no "code checks the day" line keeps targets out of the plate's judgement.
    expect((q.question as { instructions: string }).instructions).not.toContain("code checks");
  });

  it("a plate with a dish that has no numbers shows none", () => {
    const m = meal("2026-12-03", "Lunch", ["Phulka", "Mystery curry"], ["asha"]);
    expect(plateOf(decisionItems(input(withAsha({ nutrition: { on: true } }), true, [m])), "asha").text).not.toContain("≈");
  });

  it("tracking off: plate questions unchanged", () => {
    const h = withAsha({ targets });
    const plain = decisionItems(input(h, false)).map((x) => x.question);
    expect(decisionItems(input(h, true)).map((x) => x.question)).toEqual(plain);
    expect(decisionItems(input(withAsha({ nutrition: { on: false }, targets }), true)).map((x) => x.question)).toEqual(plain);
  });

  it("a target reads as its number only, with no level (owner, 15 Dec: any number is firm)", async () => {
    const { targetsText } = await import("./nutrition");
    expect(targetsText(withAsha({ nutrition: { on: true }, targets: [targets[0]] }), "asha")).toBe("at least 60 g protein");
    expect(targetsText(withAsha({ nutrition: { on: true }, targets: [{ ...targets[0], level: "guidance" }] }), "asha")).toBe("at least 60 g protein");
  });

  it("a portion a revise changed at the meal is said with that plate, with the usual one, and both scorers hold it to a sane size (owner, 16 Dec)", async () => {
    const { platesText, SCORE_SYSTEM } = await import("./score");
    const { MEAL_GUIDE } = await import("./decide");
    const { withMealPortions } = await import("./nutrition");
    const m = { ...meal("2026-12-03", "Lunch", ["Phulka", "Bhindi sabzi"], ["asha", "ravi"]), portions: [{ who: "asha", dish: "Phulka", count: 4 }] };
    // The loop hands the scorer the household with the change (loop.ts hh): the numbers count it, "usually" is the row of other meals.
    const h = withMealPortions(withAsha({ nutrition: { on: true }, targets }), [m]);
    const items = decisionItems(input(h, true, [m]));
    expect(plateOf(items, "asha").text).toBe("Asha's plate at Thu 2026-12-03 Lunch: Phulka, Bhindi sabzi (portion changed at this meal: Phulka 4 piece, usually 1) (≈ 480 kcal · 14 g protein · 80 g carbs · 8 g fat · 11 g fibre)");
    expect(plateOf(items, "ravi").text).not.toContain("portion changed");
    expect(platesText(h, m, numbersOf)).toContain("Phulka, Bhindi sabzi (portion changed at this meal: Phulka 4 piece, usually 1) (≈ 480 kcal");
    const sane = "A portion changed at one meal (said with the plate) is one a real person of that age would eat at one meal; a bigger one is not a meal for them.";
    expect(MEAL_GUIDE.replace(/\s+/g, " ")).toContain(sane);
    expect(SCORE_SYSTEM.replace(/\s+/g, " ")).toContain(sane);
  });

  it("the LLM scorer's plate lines carry the same numbers and targets, and are unchanged without numbersOf", async () => {
    const { platesText } = await import("./score");
    const h = withAsha({ nutrition: { on: true }, targets });
    const m = meal("2026-12-03", "Lunch", ["Phulka", "Bhindi sabzi"], ["asha", "ravi"]);
    expect(platesText(h, m, numbersOf)).toContain("Phulka, Bhindi sabzi (≈ 180 kcal · 5 g protein · 26 g carbs · 5 g fat · 5 g fibre) | needs: vegetarian; rice about once a week; low oil | Their nutrition targets: at least 60 g protein; at most 150 g carbs");
    expect(platesText(h, m, numbersOf)).not.toContain("code checks");
    expect(platesText(h, m)).not.toContain("≈");
    expect(platesText(h, m)).not.toContain("never lower a plate's score");
    expect(platesText(h, m)).not.toContain("nutrition targets");
  });
});

// Owner, 17 Dec (item 6; live run 7: Ekta's "maybe one roti at dinner" was a range need the scorer never saw, and plate numbers shown
// with no target failed dinners as "low-protein"): the family's own words about that person's meal reach the scorer for that meal,
// and a plate shows numbers only for someone with a number or a wish about a nutrient to judge them against.
describe("the scorer reads the family's own words about a person's meal", () => {
  const book: Record<string, { unit: string; per: object; from: string }> = {
    phulka: { unit: "piece", per: { kcal: 100, protein_g: 3, carbs_g: 18, fat_g: 1, fibre_g: 2 }, from: "model" },
    "bhindi sabzi": { unit: "katori", per: { kcal: 80, protein_g: 2, carbs_g: 8, fat_g: 4, fibre_g: 3 }, from: "model" },
  };
  const numbersOf = (d: string) => (book[d.toLowerCase()] ?? null) as never;
  const words = { id: "w1", text: "Light dinner, maybe one roti", meals: ["Dinner"], hard: false, scope: "range", said: { quote: "she has a light dinner, maybe one roti", by: "Asha", on: "2026-12-01" } };
  const withNeed = (extra: object[], on = true): Household => ({ ...HOME, tree: HOME.tree.map((n) => (n.id === "asha" ? { ...n, needs: [...n.needs, ...extra], portions: ["Phulka", "Bhindi sabzi"].map((dish) => ({ dish, count: 1, by: "model" })) }
    : n.kind === "household" ? { ...n, nutrition: { on } } : n)) }) as never;
  const input = (h: Household, toScore: PlannedMeal[]) => ({ household: h, plan: toScore, history: [], toScore, changeable: [], findings: [], numbersOf }) as never;
  const plateOf = (items: ReturnType<typeof decisionItems>, ref: string) => items.find((x) => x.kind === "plate" && x.ref === ref)!;

  it("a range need naming this meal: its quote is on that person's plate question and in the LLM scorer's line, at that meal only", async () => {
    const { platesText } = await import("./score");
    const h = withNeed([words]);
    const dinner = meal("2026-12-03", "Dinner", ["Phulka", "Bhindi sabzi"], ["asha", "ravi"]);
    const lunch = meal("2026-12-03", "Lunch", ["Phulka", "Bhindi sabzi"], ["asha", "ravi"]);
    const at = (m: PlannedMeal, who: string) => (plateOf(decisionItems(input(h, [m])), who).question as { instructions: string }).instructions;
    expect(at(dinner, "asha")).toContain(`The family's own words about Asha's Dinner: "she has a light dinner, maybe one roti".`);
    expect(at(lunch, "asha")).not.toContain("The family's own words");
    expect(at(dinner, "ravi")).not.toContain("The family's own words");
    expect(platesText(h, dinner, numbersOf)).toContain(`| the family's own words about this meal: "she has a light dinner, maybe one roti"`);
    expect(platesText(h, lunch, numbersOf)).not.toContain("the family's own words");
  });

  it("tracked with no target and no wish about a nutrient: no numbers on the plate; a wish about one shows them", () => {
    const lunch = meal("2026-12-03", "Lunch", ["Phulka", "Bhindi sabzi"], ["asha"]);
    expect(plateOf(decisionItems(input(withNeed([]), [lunch])), "asha").text).not.toContain("≈");
    const wish = { id: "w2", text: "More protein", meals: [], hard: false, scope: "range", nutrients: ["protein_g"], said: { quote: "more protein", by: "Asha", on: "2026-12-01" } };
    expect(plateOf(decisionItems(input(withNeed([wish]), [lunch])), "asha").text).toContain("(≈ 180 kcal");
  });
});

// Live run 6: with no target set, the scorer failed a stated light dinner as "too light", pushing rounds toward heavier dinners.
describe("a meal the family described is judged against their description", () => {
  it("the meal guides say so, and only a stated number makes a meal short", async () => {
    const { MEAL_GUIDE } = await import("./decide");
    const { SCORE_SYSTEM } = await import("./score");
    for (const text of [MEAL_GUIDE, SCORE_SYSTEM].map((t) => t.replace(/\s+/g, " "))) {
      expect(text).toContain("A meal the family described for someone is judged against that description");
      expect(text).toContain("never too light or too small for them");
      expect(text).toContain("Only a number the family stated makes a meal short of something");
    }
  });
});

// Live run 8 bug 10: the planner log cut a scorer's reason at about 90 characters ("which is i..."); the reason lives only in the
// db then. Kept whole up to 400 characters.
describe("the scores in the planner log", () => {
  it("keep a scorer's reason whole up to 400 characters", async () => {
    const { scoresLog } = await import("./score");
    const why = "Ekta's plate has only vegetable pulao and cucumber salad, which is incomplete for her because it lacks the roti with sabzi or salad she needs at dinner, as the family said.";
    const long = "x".repeat(450);
    const s = { meals: [{ date: "2026-12-22", meal: "Dinner", plates: [{ who: "wife", score: 3.2, ok: false, why }] }], sessions: [],
      variety: { score: 4, ok: false, why: long, meals: [] }, needs: [{ id: "n1", met: false, why, meals: ["2026-12-22 Dinner"] }] };
    const log = scoresLog(s as never, [{ id: "wife", kind: "person", name: "Ekta" }] as never);
    expect(log).toContain(`Ekta 3.2 FAIL (${why})`);
    expect(log).toContain(`NOT MET (${why})`);
    expect(log).toContain(`${"x".repeat(397)}...`);
    expect(log).not.toContain("x".repeat(398));
  });
});

// Owner, 20 Dec: code finds, the scorer decides. Code's findings on a meal are read into that meal's plate questions; a changed
// meal gets one check of its own (did it change something nobody asked for); a need code can check by its shape is still asked.
describe("code's findings in the decision scorer's questions", () => {
  const lunch = meal("2026-12-03", "Lunch", ["Phulka", "Egg curry"], ["asha", "ravi"]);
  const base = { household: HOME as unknown as Household, plan: [lunch], history: [], toScore: [lunch], changeable: [], findings: [] };
  it("a finding about one person's plate is in that plate's question only; a finding on the meal is on every plate", () => {
    const items = decisionItems({ ...base, notes: [{ key: "2026-12-03 Lunch", who: "asha", text: "the rule says no egg; the plate has Egg curry." },
      { key: "2026-12-03 Lunch", who: null, text: "Phulka comes 3 times." }] } as never);
    const plate = (ref: string) => items.find((x) => x.kind === "plate" && x.ref === ref)!;
    expect((plate("asha").question as { instructions: string }).instructions).toContain("Code found: the rule says no egg; the plate has Egg curry. Phulka comes 3 times.");
    expect((plate("ravi").question as { instructions: string }).instructions).toContain("Code found: Phulka comes 3 times.");
    expect((plate("ravi").question as { instructions: string }).instructions).not.toContain("no egg");
  });
  it("a changed meal gets one check that it changed nothing the family did not ask for, scored as a need of this run", () => {
    const items = decisionItems({ ...base, before: { "2026-12-03 Lunch": "Phulka, Bhindi sabzi" }, change: "more protein for Asha" } as never);
    const check = items.find((x) => x.ref === "unasked:2026-12-03 Lunch")!;
    expect(check.kind).toBe("need");
    expect((check.question as { instructions: string }).instructions).toContain("before this change: Phulka, Bhindi sabzi");
    expect((check.question as { instructions: string }).instructions).toContain('The family asked: "more protein for Asha"');
    expect(decisionItems(base as never).some((x) => x.ref.startsWith("unasked:"))).toBe(false);
  });
  it("a need code can check by its shape is asked of the scorer too", () => {
    const shaped = { ...HOME, tree: HOME.tree.map((n) => (n.id === "asha" ? { ...n, needs: [{ id: "a-two", text: "2 phulkas for Asha", meals: ["Lunch"], hard: true, scope: "plate",
      shape: { kind: "count", target: { dish: "phulka", count: 2 } }, said: { quote: "2 phulkas" } }] } : n)) };
    const items = decisionItems({ ...base, household: shaped as unknown as Household } as never);
    expect(items.some((x) => x.kind === "need" && x.ref === "a-two")).toBe(true);
  });
});
