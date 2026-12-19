// The planner's own nutrition question (owner, 17 Dec). Written from the owner's words before the code:
//   - "the soft wish should ask the follow up question. If they dont give a number it stays soft." A nutrition wish with no number is
//     saved soft at once and the planner asks ONE follow-up for a number (it never suggests one). A number in the reply is a firm
//     target (the normal path, the wish it answers gone); no number, "no idea" or no reply: it stays soft. Asked once per wish.
//   - Weight loss for a child: never asked for a number, never planned as a deficit; handed back to the family as a fact.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import type { Need, TreeNode } from "./types";

const NOW = () => new Date("2026-12-17T10:00:00");
const HOME = { usuallyHome: true };
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: HOME, said: [], ...extra });
const TREE = [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: HOME, said: [], nutrition: { on: true } },
  person("self", "Viru", { sex: "man", adult: true }), person("wife", "Ekta", { sex: "woman", adult: true }), person("son", "Anay", { age: 9, sex: "man" })];
const ROUTINE = { meals: [{ name: "Breakfast", usual: "idli or poha" }, { name: "Lunch", usual: "roti sabzi dal" }, { name: "Dinner", usual: "light" }], where: [], cooks: [], words: [] };
const read = (extra: object) => ({ answered: [], saved: [], plan_ok: false, touches: [], ...extra });
const wish = (node: string, text: string, extra: object = {}) => ({ node, text, meals: [], hard: false, scope: "range", nutrients: ["protein_g"], said: { quote: text, by: "Viru" }, ...extra });

async function home(reads: object[], o: { tree?: object[]; facts?: object; answers?: Record<string, unknown[]> } = {}) {
  const model = fakeModel({ read: reads, ...o.answers });
  const k = await boot({ model, now: NOW, ...(o.facts ? { household: async () => o.facts } : {}) });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: (o.tree ?? TREE) as never, routine: ROUTINE as never },
    setup: { ...stored.setup, firstPlan: { from: "2026-12-10", to: "2026-12-16" }, settledAt: "2026-12-11T10:00:00.000Z" } }, "test");
  return { k, model };
}
const tree = (k: Awaited<ReturnType<typeof boot>>) => k.planner.week.households.load().household.tree as TreeNode[];
const needsOf = (k: Awaited<ReturnType<typeof boot>>, id: string): Need[] => tree(k).find((n) => n.id === id)?.needs ?? [];
let line = 0;
const say = (k: Awaited<ReturnType<typeof boot>>, text: string) => k.op("tell", { lines: [{ id: String(++line), text, who: "Viru" }] });

describe("a nutrition wish with no number (owner, 17 Dec)", () => {
  it("is saved soft at once and the planner asks one follow-up for a number, never suggesting one; the next read sees the question", async () => {
    const { k, model } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({})]);
    const told = await say(k, "Ekta needs more protein");
    expect(needsOf(k, "wife").map((x) => [x.text, x.hard])).toEqual([["More protein", false]]);
    // Both the number and the snack would ask this turn: one short ask.
    const ask = told.ask.find((a: { id: string }) => a.id === "nutrition_ask");
    expect(ask?.text).toBe("Does Ekta have a daily number in mind for protein? And want me to add a light, healthy snack for Ekta on the days it fits?");
    expect(told.ask.filter((a: { id: string }) => a.id === "nutrition_ask").length).toBe(1);
    expect(ask.text).not.toMatch(/\d/);
    expect(model.calls[0].system).toContain('"snack_yes"');
    // The family's next line is read with the question open.
    await say(k, "hmm");
    expect(model.calls[1].user).toContain("Does Ekta have a daily number in mind for protein?");
  });

  it("update_plan's answer carries the ask tell opened: the Butler replies after it, so the ask is never dropped (live 10 t3)", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } })]);
    const told = await say(k, "Ekta needs more protein");
    const ask = told.ask.find((a: { id: string }) => a.id === "nutrition_ask");
    expect(ask).toBeTruthy();
    const up = await k.op("update_plan", { meals: told.plan_update?.meals ?? [] });
    expect(up.ask.filter((a: { id: string }) => a.id === "nutrition_ask")).toEqual([ask]);
    // Sent once (review R4-5): a later update_plan before the family's reply (the fallback, another Butler call) does not repeat it.
    const again = await k.op("update_plan", {});
    expect((again.ask ?? []).filter((a: { id: string }) => a.id === "nutrition_ask")).toEqual([]);
    // Still open for the family's reply.
    expect(k.planner.week.households.load().setup.nutritionAsk?.text).toBe(ask.text);
  });

  it("a number in the reply is a firm target, the wish it answers gone; never asked again", async () => {
    const target = { node: "wife", nutrient: "protein_g", min: 70, max: null, quote: "about 70 g a day" };
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({ nutrition: { targets: { upsert: [target] } } })]);
    await say(k, "Ekta needs more protein");
    const told = await say(k, "about 70 g a day");
    const ekta = tree(k).find((n) => n.id === "wife")!;
    expect(ekta.targets?.map((t) => [t.nutrient, t.min])).toEqual([["protein_g", 70]]);
    expect(ekta.needs).toEqual([]);
    // The number part is answered and closed; the snack part, not answered, is asked once more on its own (live run 8 bug 8).
    expect(told.ask.find((a: { id: string }) => a.id === "nutrition_ask")?.text).toBe("Want me to add a light, healthy snack for Ekta on the days it fits?");
    expect(k.planner.week.households.load().setup.nutritionAsk?.number).toEqual([]);
  });

  it("no number (\"no idea\"): it stays soft, and the same wish said again is never asked about again", async () => {
    const saved: { id?: string } = {};
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({ number_none: true, snack_yes: false }),
      () => read({ needs: { upsert: [{ ...wish("wife", "More protein, she is always tired"), id: saved.id }] } })]);
    await say(k, "Ekta needs more protein");
    const told = await say(k, "no idea");
    expect(needsOf(k, "wife").map((x) => x.text)).toEqual(["More protein"]);
    expect(told.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(tree(k).find((n) => n.id === "wife")!.targets ?? []).toEqual([]);
    saved.id = needsOf(k, "wife")[0].id;
    const later = await say(k, "she really needs more protein, she is always tired");
    expect(needsOf(k, "wife").map((x) => x.id)).toEqual([saved.id]);
    expect(later.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
  });

  // Live run 8 bug 8: "80 g a day." became a target and her soft "more protein" stayed; the snack-only reply had closed the whole ask.
  it("a firm target saved for a person and nutrient replaces their soft wish for it, asked for or not", async () => {
    const more = { id: "more-protein", text: "more protein", meals: [], hard: false, nutrients: ["protein_g"], scope: "range", said: { quote: "Ekta needs more protein", by: "Viru" } };
    const fibre = { ...more, id: "more-fibre", text: "more fibre", nutrients: ["fibre_g"] };
    const withWish = TREE.map((n) => (n.id === "wife" ? { ...n, needs: [more, fibre] } : n));
    const { k } = await home([read({ nutrition: { targets: { upsert: [{ node: "wife", nutrient: "protein_g", min: 80, max: null, quote: "80 g a day" }] } } })], { tree: withWish });
    await say(k, "80 g a day for Ekta");
    expect(needsOf(k, "wife").map((x) => x.id)).toEqual(["more-fibre"]);
    expect(tree(k).find((n) => n.id === "wife")!.targets?.map((t) => [t.nutrient, t.min])).toEqual([["protein_g", 80]]);
  });

  it("the combined ask closes each part only when it is answered: a snack-only answer leaves the number question, asked once more, then never", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({ snack_yes: false }), read({}), read({})]);
    await say(k, "Ekta needs more protein");
    const again = await say(k, "no snack for her");
    expect(again.ask.find((a: { id: string }) => a.id === "nutrition_ask")?.text).toBe("Does Ekta have a daily number in mind for protein?");
    expect(k.planner.week.households.load().setup.nutritionAsk?.number.map((e) => e.who)).toEqual(["wife"]);
    const after = await say(k, "ok thanks");
    expect(after.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(k.planner.week.households.load().setup.nutritionAsk ?? null).toBeNull();
    expect((await say(k, "fine")).ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(needsOf(k, "wife").map((x) => x.text)).toEqual(["More protein"]);
  });

  it("\"no number\" closes the number part at once; the read is told how to say it", async () => {
    const { k, model } = await home([read({ needs: { upsert: [wish("self", "Eat a bit lighter", { nutrients: ["kcal"] })] } }), read({ number_none: true }), read({})]);
    await say(k, "I want to eat a bit lighter");
    const told = await say(k, "no number, just lighter");
    // Only the snack part was unanswered: asked once more on its own.
    expect(told.ask.find((a: { id: string }) => a.id === "nutrition_ask")?.text).toBe("Want me to add a light, healthy snack for you on the days it fits?");
    expect(model.calls[0].system).toContain('"number_none"');
  });

  it("weight loss for a child: never asked for a number, never saved as a wish to plan; handed back to the family as a fact", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("son", "Lose some weight", { nutrients: ["kcal"], lose_weight: true })] } })]);
    const told = await say(k, "Anay should lose some weight");
    expect(needsOf(k, "son")).toEqual([]);
    expect(told.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(told.notes.join(" ")).toContain("Anay");
    expect(told.notes.join(" ")).toContain("never plans a child's meals to lose weight");
  });

  // Live eval, 17 Dec: a home whose ages are only in Flock's household facts (none on the tree) was never asked: ages are read
  // from the facts first, as the portions read them.
  it("ages only in the household facts: the adult is asked for a number, the child's weight loss is not kept", async () => {
    const bare = TREE.map((n) => { const { age: _a, adult: _d, ...rest } = n as Record<string, unknown>; return rest; });
    const facts = { "household.people": [{ name: "Viru", relation: "self", age: 41 }, { name: "Ekta", relation: "wife", age: 38 }, { name: "Anay", relation: "son", age: 9, group: "child" }] };
    const a = await home([read({ needs: { upsert: [wish("wife", "More protein")] } })], { tree: bare, facts });
    expect((await say(a.k, "Ekta needs more protein")).ask.find((x: { id: string }) => x.id === "nutrition_ask")?.text).toMatch(/^Does Ekta have a daily number in mind for protein\?/);
    const b = await home([read({ needs: { upsert: [wish("son", "Lose some weight", { nutrients: ["kcal"], lose_weight: true })] } })], { tree: bare, facts });
    const told = await say(b.k, "Anay should lose some weight");
    expect(needsOf(b.k, "son")).toEqual([]);
    expect(told.notes.join(" ")).toContain("never plans a child's meals to lose weight");
  });

  it("an adult's wish to lose weight is asked for a daily calorie number", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("self", "Lose weight", { nutrients: ["kcal"], lose_weight: true })] } })]);
    const told = await say(k, "I want to lose weight");
    expect(needsOf(k, "self").map((x) => [x.text, x.hard, x.loseWeight])).toEqual([["Lose weight", false, true]]);
    expect(told.ask.find((a: { id: string }) => a.id === "nutrition_ask")?.text).toMatch(/^Do you have a daily number in mind for calories\?/);
  });
});

// Owner, 17 Dec: "adding more smaller meals is also important. like having a light but healthy snack so that you dont feel too hungry
// in dinner." Offered once per person, never added silently; a yes adds a slot for that person, planned like any slot.
describe("the light snack offer (owner, 17 Dec)", () => {
  const target = { node: "wife", nutrient: "protein_g", min: 70, max: null, quote: "70 g of protein a day for Ekta" };
  it("a target and three meals a day: offered once for that person; a yes adds a slot for them alone, planned on the planned days", async () => {
    const { k, model } = await home([read({ nutrition: { targets: { upsert: [target] } } }), read({ snack_yes: true })]);
    const pm = k.planner.week.plans;
    pm.save([{ date: "2026-12-18", meal: "Lunch", status: "planned", dishes: ["Phulka"], plates: [] }, { date: "2026-12-19", meal: "Lunch", status: "planned", dishes: ["Phulka"], plates: [] }] as never, "test");
    const told = await say(k, "Ekta should get 70 g of protein a day");
    expect(told.ask.find((a: { id: string }) => a.id === "nutrition_ask")?.text).toBe("Want me to add a light, healthy snack for Ekta on the days it fits?");
    const before = k.planner.week.households.load().household.routine.meals.length;
    await say(k, "yes please");
    const meals = k.planner.week.households.load().household.routine.meals;
    expect(meals.length).toBe(before + 1);
    const snack = meals.find((m) => m.for?.includes("wife"))!;
    expect(snack.for).toEqual(["wife"]);
    // Planned like any slot, only its own slot-days, on the days already planned.
    const planCall = model.calls.find((c) => c.purpose === "plan");
    expect(planCall?.user).toContain(`2026-12-18|${snack.name}`);
    expect(planCall?.user).toContain(`2026-12-19|${snack.name}`);
    expect(planCall?.user).not.toContain("2026-12-20|");
    expect(planCall?.user).not.toContain("2026-12-18|Lunch\n");
    expect(k.planner.week.households.load().setup.nutritionAsk ?? null).toBeNull();
  });

  // Live run 8 bug 12: the yes to "an evening snack" made a slot named "Snack" with no time.
  it("a yes keeps the name and time the reply or the offer named; the read is told how to give them", async () => {
    const { k, model } = await home([read({ nutrition: { targets: { upsert: [target] } } }), read({ snack_yes: true, snack_slot: { name: "Evening snack", time: "17:30" } })]);
    await say(k, "Ekta should get 70 g of protein a day");
    await say(k, "yes, an evening snack around 5:30");
    const snack = k.planner.week.households.load().household.routine.meals.find((m) => m.for?.includes("wife"))!;
    expect([snack.name, snack.time, snack.for]).toEqual(["Evening snack", "17:30", ["wife"]]);
    expect(model.calls[1].system).toContain('"snack_slot"');
    // The Week page reads whose slot it is.
    const { familyView } = await import("../family");
    expect(familyView(k.planner.week.households.load().household).slots.find((x) => x.name === "Evening snack")).toEqual({ name: "Evening snack", for: ["Ekta"] });
    // A name already taken by a slot for exactly these people is that slot (round 15, live run 14: never a second one); taken by
    // someone else's: the person's name is added; no name read: "Snack", as before.
    const { withSnackSlot } = await import("./nutritionAsk");
    const h = k.planner.week.households.load().household;
    const again = withSnackSlot(h, ["wife"], { name: "Evening snack", time: "17:00" })!;
    expect(again.slot).toBe("Evening snack");
    expect(again.household.routine.meals.length).toBe(h.routine.meals.length);
    const son = withSnackSlot(h, ["son"], { name: "Evening snack", time: null })!;
    expect(son.slot).toMatch(/^Evening snack for /);
    expect(son.household.routine.meals.length).toBe(h.routine.meals.length + 1);
    expect(withSnackSlot(h, ["son"], null)?.slot).toBe("Snack");
  });

  // Live run 14 t4: the reply's read saved the slot "Evening snack" for her itself, and the snack yes then added "Evening snack for
  // Ekta" beside it: one slot only, planned; never an empty twin.
  it("a yes whose read also saves the slot for her makes one slot, with the snack's words", async () => {
    const slot = { routine: { slots: { upsert: [{ id: null, name: "Evening snack", for: ["wife"], time: "17:00", weekdays: [] }] } } };
    const { k } = await home([read({ nutrition: { targets: { upsert: [target] } } }), read({ ...slot, snack_yes: true, snack_slot: { name: "Evening snack", time: "17:00" } })]);
    await say(k, "Ekta should get 70 g of protein a day");
    await say(k, "Yes, add an evening snack for her.");
    const mine = k.planner.week.households.load().household.routine.meals.filter((m) => m.for?.includes("wife"));
    expect(mine.map((m) => [m.name, m.time, m.usual])).toEqual([["Evening snack", "17:00", "A light, healthy snack"]]);
  });

  it("a no: never asked again, the slots unchanged", async () => {
    const more = { ...target, min: 80, quote: "make it 80 g" };
    const { k } = await home([read({ nutrition: { targets: { upsert: [target] } } }), read({ snack_yes: false }), read({ nutrition: { targets: { upsert: [more] } } })]);
    await say(k, "Ekta should get 70 g of protein a day");
    const before = k.planner.week.households.load().household.routine.meals;
    await say(k, "no snacks");
    const later = await say(k, "make it 80 g");
    expect(k.planner.week.households.load().household.routine.meals).toEqual(before);
    expect(later.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
  });

  it("someone who already eats a smaller meal in their day (four slots) is not offered one", async () => {
    const { k } = await home([read({ nutrition: { targets: { upsert: [target] } } })]);
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, routine: { ...cur.household.routine, meals: [...cur.household.routine.meals, { name: "Evening tea" }] } } } as never, "test");
    const told = await say(k, "Ekta should get 70 g of protein a day");
    expect(told.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
  });
});

// Live run 8 bug 3: the snack yes ran rangeRun(... { fillOnly, slots: ["Snack"] }), and its revise rounds rewrote 11 dinners.
describe("a slot-only run (the snack yes)", () => {
  const target = { node: "wife", nutrient: "protein_g", min: 70, max: null, quote: "70 g of protein a day for Ekta" };
  it("keeps every other slot-day exactly as it was: the revise may change only the new slot's meals", async () => {
    const lunch = (date: string, dishes: string[]) => ({ date, meal: "Lunch", status: "cook", dishes, plates: [{ who: "household", dishes }] });
    const snack = (date: string, dishes: string[], name: string) => ({ date, meal: name, status: "cook", dishes, plates: [{ who: "wife", dishes }] });
    // The snack's name is the routine's, read from the plan prompt: every answer is built from it.
    const nameOf = (req: { user: string }) => /2026-12-18\|([^|\n]+)/.exec(req.user.split("\n").filter((l) => !l.includes("|Lunch")).join("\n"))?.[1]?.trim() ?? "Snack";
    const plan = (req: { user: string }) => ({ meals: ["2026-12-18", "2026-12-19"].map((d) => snack(d, ["Roasted chana"], nameOf(req))) });
    // The scorer fails both lunches (Ekta's plate) and passes the snacks: a whole-range revise would rewrite the lunches.
    const score = (req: { user: string }) => ({
      meals: ["2026-12-18", "2026-12-19"].flatMap((d) => [{ date: d, meal: "Lunch", plates: [{ who: "wife", score: 2, ok: false, why: "needs more protein" }, { who: "self", score: 9, ok: true, why: "fine" }] },
        { date: d, meal: nameOf(req), plates: [{ who: "wife", score: 3, ok: false, why: "too small" }] }]),
      sessions: [], variety: { score: 8, ok: true, why: "varied", meals: [] },
      // An older need the scorer says is not met at the lunches (live run 8: Ekta's roti need named all 11 dinners).
      needs: [{ id: "n-lunch", met: false, why: "not kept at lunch", meals: ["2026-12-18 Lunch", "2026-12-19 Lunch"] }] });
    const revise = (req: { user: string }) => ({ meals: ["2026-12-18", "2026-12-19"].flatMap((d) => [lunch(d, ["Paneer bhurji", "Phulka"]), snack(d, ["Sprouts chaat"], nameOf(req))]) });
    const withNeed = TREE.map((n) => (n.id === "wife" ? { ...n, needs: [{ id: "n-lunch", text: "A bigger lunch", meals: ["Lunch"], hard: false, said: { quote: "Ekta likes a bigger lunch" } }] } : n));
    const { k, model } = await home([read({ nutrition: { targets: { upsert: [target] } } }), read({ snack_yes: true })], { tree: withNeed, answers: { plan: [plan], score: [score], revise: [revise] } });
    const pm = k.planner.week.plans;
    pm.save([lunch("2026-12-18", ["Phulka", "Aloo gobi"]), lunch("2026-12-19", ["Phulka", "Bhindi"])] as never, "test");
    await say(k, "Ekta should get 70 g of protein a day");
    await say(k, "yes please");
    const lunches = pm.list("2026-12-18", "2026-12-19").filter((m) => m.meal === "Lunch").map((m) => m.dishes);
    expect(lunches).toEqual([["Phulka", "Aloo gobi"], ["Phulka", "Bhindi"]]);
    const asked = model.calls.filter((c) => c.purpose === "revise").map((c) => c.user);
    expect(asked.length).toBeGreaterThan(0);
    for (const u of asked) expect(u).not.toContain("not kept at lunch");
  });
});
