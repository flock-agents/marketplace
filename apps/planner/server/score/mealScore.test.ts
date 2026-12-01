// One meal's gates and scores (score/gates.ts, mealScore.ts, choose.ts pickBest; design 07) on meals built by hand: a full plate
// for everyone, critical needs, the Ease cut-off, People as the lowest eater, a busy meal's weights, planned leftovers.
import { describe, expect, it } from "bun:test";
import { DEFAULT_PROFILE } from "./profile";
import { mealWeights, scoreMeal } from "./mealScore";
import { pickBest } from "./choose";
import { mealFlags } from "./flags";
import type { DishView, EaterView, MealView, Role } from "./types";
import { dishMinutes } from "./window";
import { atomItems, atomSystem } from "./atoms";
import { keptByScores } from "../repair";

const dish = (name: string, role: Role, o: Partial<DishView> = {}): DishView => ({ name, key: name.toLowerCase(), kind: null, role, isNew: false, forPeople: [], notFor: [],
  prep: null, cuisines: [], made: false, note: null, ...o });
const eater = (name: string, plate: DishView[], o: Partial<EaterView> = {}): EaterView => ({ name, plate, breaks: [], portionForm: null, likes: [], dislikes: [], goals: [],
  shoulds: [], relaxedBefore: false, ...o });
const window = (o: Partial<MealView["window"]> = {}): MealView["window"] => ({ minutes: 60, busy: false, group: "cook:0:0", groupPrep: 40, reason: "the cook's visit", ...o });
/** A meal whose eaters each get what they can of its dishes (not_for and for_people kept). */
function meal(dishes: DishView[], people: string[], o: Partial<MealView> = {}, eo: Record<string, Partial<EaterView>> = {}): MealView {
  const plate = (p: string) => dishes.filter((d) => !d.notFor.includes(p) && (!d.forPeople.length || d.forPeople.includes(p)));
  return { date: "2026-12-01", weekday: "Tue", slot: "Dinner", meal: "dinner", dishes, eaters: people.map((p) => eater(p, plate(p), eo[p])), window: window(),
    sinceSame: null, sinceKind: null, frequency: [], cuisines: [], today: null, ...o };
}
const gate = (m: MealView, g: string) => scoreMeal(m, DEFAULT_PROFILE).gates.find((x) => x.gate === g)!;

describe("the full-plate gate: nobody left without a main and their staple", () => {
  const rice = dish("Rice", "staple", { notFor: ["Appa"] }), dal = dish("Dal tadka", "main");
  it("a dinner of rice and dal leaves Appa (no rice at night) without a staple: invalid, overall 0", () => {
    const s = scoreMeal(meal([rice, dal], ["Shiva", "Appa"]), DEFAULT_PROFILE);
    expect(s.valid).toBe(false);
    expect(s.overall).toBe(0);
    expect(s.gates.find((g) => g.gate === "full_plate")).toMatchObject({ ok: false, who: ["Appa"], reason: "Appa: no rice or bread they can eat" });
  });
  it("his own phulkas beside it make his plate full", () => {
    const s = scoreMeal(meal([rice, dal, dish("Phulka", "staple", { forPeople: ["Appa"] })], ["Shiva", "Appa"]), DEFAULT_PROFILE);
    expect(s.valid).toBe(true);
    expect(s.overall).toBeGreaterThan(0);
  });
  it("a dish that is a meal by itself is a full plate; only a chutney is not", () => {
    expect(gate(meal([dish("Poha", "complete")], ["Evaani"]), "full_plate").ok).toBe(true);
    expect(gate(meal([dish("Chutney", "side")], ["Evaani"]), "full_plate")).toMatchObject({ ok: false, reason: "Evaani: only sides" });
  });
});

describe("the critical gate and the Ease cut-off", () => {
  it("a dish on someone's plate that breaks their need fails it, whatever the scores", () => {
    const m = meal([dish("Egg curry", "main"), dish("Roti", "staple")], ["Meera"], {}, { Meera: { breaks: ["Egg curry has egg: against Meera's rule \"no eggs\""] } });
    expect(gate(m, "critical")).toMatchObject({ ok: false, who: ["Meera"] });
  });
  it("a baby who needs pureed food with only sides on their plate fails it", () => {
    expect(gate(meal([dish("Papad", "side")], ["Ira"], {}, { Ira: { portionForm: "puree" } }), "critical").ok).toBe(false);
  });
  it("five dishes in a tight window are too much work: below the cut-off", () => {
    const five = ["Rice", "Sambar", "Rasam", "Poriyal", "Kootu"].map((n, i) => dish(n, i ? "main" : "staple", { isNew: i > 2 }));
    const s = scoreMeal(meal(five, ["Shiva"], { window: window({ minutes: 20, groupPrep: 140, busy: true }) }), DEFAULT_PROFILE);
    expect(s.scores.ease).toBeLessThan(DEFAULT_PROFILE.ease_cutoff);
    expect(s.gates.find((g) => g.gate === "ease_cutoff")!.ok).toBe(false);
  });
});

describe("the scores", () => {
  it("People is the lowest eater's Person score, never averaged away", () => {
    const m = meal([dish("Bhindi", "main"), dish("Roti", "staple")], ["Shiva", "Agastya"], {}, { Agastya: { dislikes: ["bhindi"] }, Shiva: { likes: ["bhindi"] } });
    const s = scoreMeal(m, DEFAULT_PROFILE);
    expect(s.scores.person).toEqual({ Shiva: 10, Agastya: 2 });
    expect(s.scores.people).toBe(2);
  });
  it("a busy meal shifts weight from People to Ease and relaxes likes; the gates hold", () => {
    const calm = mealWeights(DEFAULT_PROFILE, { meal: "lunch", window: window() }), busy = mealWeights(DEFAULT_PROFILE, { meal: "lunch", window: window({ busy: true }) });
    expect(calm).toEqual({ household: 20, people: 35, variety: 15, ease: 30 });
    expect(busy.ease).toBe(45);
    expect(busy.people).toBe(25);
    const m = meal([dish("Dal", "main"), dish("Rice", "staple")], ["Shiva"], { window: window({ busy: true }) }, { Shiva: { likes: ["paneer"], dislikes: ["karela"] } });
    expect(scoreMeal(m, DEFAULT_PROFILE).scores.person.Shiva).toBeGreaterThan(scoreMeal({ ...m, window: window() }, DEFAULT_PROFILE).scores.person.Shiva);
  });
  it("a liked dish back at a freer meal after a busy one scores higher than none", () => {
    const back = (plate: string) => scoreMeal(meal([dish(plate, "main"), dish("Roti", "staple")], ["Shiva"], {}, { Shiva: { likes: ["paneer"], relaxedBefore: true } }), DEFAULT_PROFILE);
    expect(back("Palak paneer").scores.person.Shiva).toBeGreaterThan(back("Lauki").scores.person.Shiva);
  });
  it("a planned leftover counts as made: fewer dishes to make", () => {
    const fresh = meal([dish("Rajma", "main"), dish("Rice", "staple")], ["Shiva"]);
    const left = meal([dish("Rajma", "main", { made: true }), dish("Rice", "staple")], ["Shiva"]);
    expect(scoreMeal(left, DEFAULT_PROFILE).scores.ease).toBeGreaterThan(scoreMeal(fresh, DEFAULT_PROFILE).scores.ease);
  });
});

describe("generation keeps the best valid candidate", () => {
  const valid = (overall: number) => ({ valid: true, overall, gates: [], scores: { household: 0, people: 0, variety: 0, ease: overall, person: {} } }) as any;
  const invalid = (ease: number, failed = 1) => ({ valid: false, overall: 0, gates: Array.from({ length: failed }, () => ({ ok: false })), scores: { household: 0, people: 0, variety: 0, ease, person: {} } }) as any;
  it("the variety's first stays unless another valid one beats it by the margin", () => {
    expect(pickBest([{ i: 0, s: valid(7) }, { i: 1, s: valid(7.5) }])).toBe(0);
    expect(pickBest([{ i: 0, s: valid(6) }, { i: 1, s: valid(8) }])).toBe(1);
  });
  it("an invalid first gives way to a valid one; none valid: the least bad", () => {
    expect(pickBest([{ i: 0, s: invalid(9) }, { i: 2, s: valid(5) }])).toBe(2);
    expect(pickBest([{ i: 0, s: invalid(9, 2) }, { i: 1, s: invalid(3, 1) }])).toBe(1);
  });
});

describe("a meal no template made work is asked about in plain words, never the score's", () => {
  const rice = dish("Steamed rice", "staple"), dal = dish("Moong dal", "main");
  const flagOf = (people: string[], plates: { meal: "lunch"; who: string | null; kind: null; needs: string[] }[], dishes = [rice, dal]) =>
    mealFlags([{ score: scoreMeal(meal(dishes, people, { slot: "Lunch", meal: "lunch", date: "2026-12-05", weekday: "Sat" }), { ...DEFAULT_PROFILE, plates }), dishes: dishes.map((d) => d.name) }]);
  it("everyone short: what they usually have with its dishes; one person: what they do", () => {
    const roti = [{ meal: "lunch" as const, who: null, kind: null, needs: ["side"] }];
    expect(flagOf(["Yogesh", "Kritika"], roti)[0].gap).toEqual({ id: "meal:2026-12-05|lunch", ask: "What do you usually have with the steamed rice and moong dal for Saturday lunch?",
      why: "Yogesh: nothing on the side; Kritika: nothing on the side", topic: "meals" });
    expect(flagOf(["Yogesh", "Kritika"], [{ ...roti[0], who: "Kritika" }])[0].gap.ask).toBe("What does Kritika usually have with the steamed rice and moong dal for Saturday lunch?");
  });
  it("a meal that passes every gate asks nothing", () => {
    expect(flagOf(["Kritika"], [])).toEqual([]);
  });
});

describe("a dish's cooking time: the kind's estimate, longer for soaked beans or marinated meat, the family's own time over both", () => {
  it("estimates by the dish's place on the plate; an unknown dish is a main", () => {
    expect([dishMinutes(dish("Roti", "staple")), dishMinutes(dish("Bhindi", "main")), dishMinutes(dish("Our own thing", "main")), dishMinutes(dish("Curd", "side"))]).toEqual([15, 25, 25, 5]);
  });
  it("a dish soaked the night before cooks longer; a planned leftover costs nothing", () => {
    expect(dishMinutes(dish("Rajma", "main", { prep: "soak_overnight" }))).toBe(45);
    expect(dishMinutes(dish("Idli", "complete", { prep: "ferment_overnight" }))).toBe(25);
    expect(dishMinutes(dish("Rajma", "main", { prep: "soak_overnight", made: true }))).toBe(0);
  });
  it("the family's words stand: rajma takes long, pasta (any pasta) is 15 minutes; a new dish still takes a little longer", () => {
    const said = [{ dish: "rajma", minutes: 60 }, { dish: "pasta", minutes: 15 }];
    expect(dishMinutes(dish("Rajma masala", "main", { prep: "soak_overnight" }), said)).toBe(60);
    expect(dishMinutes(dish("Penne arrabbiata", "complete", { kind: "Pasta" }), said)).toBe(15);
    expect(dishMinutes(dish("Penne arrabbiata", "complete", { kind: "Pasta", isNew: true }), said)).toBe(25);
    expect(dishMinutes(dish("Chole", "main", { prep: "soak_overnight" }), said)).toBe(45);
  });
});

describe("the hard rules are the model's judgement (owner, exp.6): code's reading is a finding, its own verdict only where the model has not answered", () => {
  const egg = dish("Egg bhurji", "complete");
  const broken = { Ravi: { breaks: [`Egg bhurji has egg: against Ravi's rule "no eggs"`], hardRules: ["no eggs"], ruleFindings: [`Egg bhurji has egg; Ravi, who keeps "no eggs", is at this meal.`] } };
  it("no answer: code's reading stands in (the fallback)", () => {
    expect(gate(meal([egg], ["Ravi"], {}, broken), "critical")).toMatchObject({ ok: false, who: ["Ravi"] });
  });
  it("the model judged the plate keeps their rules: the gate passes, whatever code read", () => {
    const judged = { meal: {}, person: {}, missed: 0, rules: { Ravi: { value: 9, reason: "judged: the family said eggs are fine for him at breakfast" } } };
    expect(gate(meal([egg], ["Ravi"], { judged }, broken), "critical").ok).toBe(true);
  });
  it("the model judged a dish goes against their rule: the gate fails with the model's why, though code read nothing", () => {
    const judged = { meal: {}, person: {}, missed: 0, rules: { Ravi: { value: 1, reason: "judged: the bhurji has egg" } } };
    expect(gate(meal([egg], ["Ravi"], { judged }), "critical")).toMatchObject({ ok: false, who: ["Ravi"], reason: "Ravi: the bhurji has egg" });
  });
});

describe("full plate and real dish: code's reading is a finding, the model's answer decides (owner, exp.8)", () => {
  const rice = dish("Rice", "staple", { notFor: ["Appa"] }), dal = dish("Dal tadka", "main");
  const judgedPlate = (value: number, reason: string) => ({ meal: {}, person: { Appa: { plate_full: { value, reason: `judged: ${reason}` } } }, missed: 0 });
  it("the model judged Appa's plate full: the gate passes, though code reads no staple; nothing zeroes the meal", () => {
    const s = scoreMeal(meal([rice, dal], ["Shiva", "Appa"], { judged: judgedPlate(9, "he has dal alone at night") }), DEFAULT_PROFILE);
    expect(s.gates.find((g) => g.gate === "full_plate")!.ok).toBe(true);
    expect(s.overall).toBeGreaterThan(0);
  });
  it("the model judged a plate short: no gate, its score is the plate_full factor and drags Appa's plate (no zero by code)", () => {
    const phulka = dish("Phulka", "staple", { forPeople: ["Appa"] });
    const s = scoreMeal(meal([rice, dal, phulka], ["Shiva", "Appa"], { judged: judgedPlate(2, "he always has sabzi too") }), DEFAULT_PROFILE);
    expect(s.gates.find((g) => g.gate === "full_plate")!.ok).toBe(true);
    expect(s.overall).toBeGreaterThan(0);
    expect(s.scores.person.Appa).toBeLessThan(s.scores.person.Shiva);
    expect(s.reasons.some((r) => r.includes("plate_full 2: judged: he always has sabzi too"))).toBe(true);
  });
  it("no answer kept (a test's fake): code's reading, as before", () => {
    expect(gate(meal([rice, dal], ["Shiva", "Appa"]), "full_plate").ok).toBe(false);
  });
  it("a kind of dish: code's gate only where the noticed question has no answer; answered, the model's word decides (repair.ts noticedMatters)", () => {
    const sabzi = dish("Sabzi", "main");
    expect(gate(meal([sabzi, dish("Roti", "staple")], ["Shiva"]), "real_dish").ok).toBe(false);
    const judged = { meal: {}, person: {}, missed: 0, noticed: { value: 8, reason: "judged: the family calls their daily dish sabzi" } };
    expect(gate(meal([sabzi, dish("Roti", "staple")], ["Shiva"], { judged }), "real_dish").ok).toBe(true);
  });
});

describe("the scores call carries the gates' findings (owner, exp.8)", () => {
  const ctx = { wordsOf: () => [], howOften: () => null, plates: () => ["rice, dal"], visitOf: () => null, plateLack: (_v: MealView, e: EaterView) => (e.name === "Appa" ? "no rice or bread they can eat" : null) };
  it("an eater's full plate question has code's reading as a finding, with the findings note; a full plate's none", () => {
    const m = meal([dish("Rice", "staple", { notFor: ["Appa"] }), dish("Dal tadka", "main")], ["Shiva", "Appa"]);
    const full = atomItems(m, [m], ctx).filter((x) => x.item.kind === "full_plate");
    expect(full.find((x) => x.who === "Appa")!.item.input.findings).toEqual(["Appa's plate reads as lacking: no rice or bread they can eat."]);
    expect(full.find((x) => x.who === "Shiva")!.item.input.findings).toBeUndefined();
    expect(atomSystem("full_plate")).toContain("automatic observations by code");
  });
  it("a dish that reads as a kind of dish is a finding of the noticed question", () => {
    const m = meal([dish("Sabzi", "main"), dish("Roti", "staple")], ["Shiva"]);
    const noticed = atomItems(m, [m], ctx).find((x) => x.item.kind === "noticed");
    expect(noticed!.item.input.findings).toEqual(["Sabzi reads like a kind of dish rather than one dish."]);
  });
});

describe("the repair keeps by the model's scores, never by counting gates (owner, exp.8)", () => {
  const s = (overall: number, gates: [string, boolean][] = []) => ({ date: "2026-12-01", slot: "Dinner", overall, valid: true, reasons: [], weights: { household: 25, people: 25, variety: 25, ease: 25 },
    scores: { household: 8, people: 8, variety: 8, ease: 8, person: {} }, gates: gates.map(([gate, ok]) => ({ gate, ok, reason: "", who: [] })) }) as any;
  const bar = () => 6;
  it("one gate fewer at the same overall and week: not kept; the week up with the meal no lower: kept", () => {
    expect(keptByScores(s(0, [["critical", false]]), { s: s(0, [["critical", false], ["full_plate", false]]), week: 5 }, 5, bar)).toBe(false);
    expect(keptByScores(s(7), { s: s(0, [["critical", false]]), week: 5 }, 5.5, bar)).toBe(true);
  });
});
