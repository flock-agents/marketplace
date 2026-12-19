// Changing one meal (family-b, 8 Dec, Manish): "just make steamed rice for dad on saturday. No need for egg curry and separate
// egg, since the satti soru already has egg in it." On prod the planner kept the egg curry and everyone's boiled eggs, and the
// reply said "Removed the egg curry and boiled eggs". A removal takes the dish off every plate of that meal, the check fails a
// meal that still has it, and the reply never claims what the saved rows do not show. Written from the family's words, before
// the prompts were changed.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { allPass, fakeModel, scoreFound, tellAndUpdate, said } from "./fakeModel.fixture";
import { hardNeedBreaks, planLoop, removedStill } from "./loop";
import type { Scorer, Scores } from "./score";
import { groundedRemovals, stillOnLines } from "./cycle";
import { READ_SCHEMA, READ_SYSTEM } from "./read";
import { scorePrompt, wantText } from "./score";
import { planPrompt } from "./plan";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-08T12:00:00+05:30"); // Tuesday noon; Saturday is 2026-12-12
const SAT = "2026-12-12";
const MANISH = "just make steamed rice for dad on saturday. No need for egg curry and separate egg, since the satti soru already has egg in it.";
const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));

async function familyB(model: ReturnType<typeof fakeModel>, change?: (f: any) => void) {
  const k = await boot({ model, now: NOW });
  const f = fixture();
  change?.(f);
  k.planner.week.households.save({ household: { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
  k.planner.week.plans.save(f.plans, "fixture");
  return k;
}
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
const meal = (k: Awaited<ReturnType<typeof familyB>>, date: string, name: string) => k.planner.week.plans.list(date, date).find((m) => m.meal === name);
const onAnyPlate = (m: PlannedMeal | undefined, re: RegExp) => (m?.plates ?? []).filter((p) => p.dishes.some((d) => re.test(d))).map((p) => p.who);

const BASE = ["Egg Satti Soru", "Moong dal", "Aloo fry", "Carrot and cucumber salad"];
const DAD = ["Steamed rice", "Moong dal", "Aloo fry", "Carrot and cucumber salad", "Kheer"];
/** Saturday lunch for everyone at it; `dadExtra` is what the planner wrongly leaves on dad's plates. */
const saturday = (dadExtra: string[] = [], packed: string[] = []) => (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [],
  plates: [
    { who: "self", dishes: BASE }, { who: "son", dishes: [...BASE, "Kheer"] }, { who: "husband", dishes: [...BASE, "Kheer"] },
    { who: "father-in-law", dishes: [...DAD, ...dadExtra] }, { who: "father", dishes: [...DAD, ...dadExtra] },
  ].map((p) => (packed.includes(p.who) ? { ...p, packed: true } : p)) })) });

const TOUCH = { date: SAT, meal: "Lunch", want: "steamed rice for father-in-law; no egg curry, no boiled eggs", remove: ["Egg curry", "Boiled eggs"] };
const read = (touch: object = TOUCH) => ({ touches: [touch], answered: [], saved: ["Steamed rice for dad on Saturday; no egg curry or boiled eggs."] });

describe("Manish's Saturday: no egg curry, no separate egg, steamed rice for dad", () => {
  it("the touch carries what was removed (the read's schema has remove)", () => {
    const touch = (READ_SCHEMA as any).properties.touches.items;
    expect(touch.properties.remove).toBeDefined();
  });

  it("a removed dish still on a plate is found, by its name or with a count ('Four boiled eggs')", () => {
    const m: PlannedMeal = { date: SAT, meal: "Lunch", status: "cook", dishes: [], plates: [
      { who: "self", dishes: ["Egg Satti Soru", "Two boiled eggs"] }, { who: "father-in-law", dishes: ["Steamed rice", "Egg curry"] }] };
    const found = removedStill([m], [{ date: SAT, meal: "Lunch", remove: ["Egg curry", "Boiled eggs"] }]);
    expect(found.some((x) => x.includes("Egg curry"))).toBe(true);
    expect(found.some((x) => /boiled egg/i.test(x))).toBe(true);
    // Egg Satti Soru has egg in it but is not a removed dish.
    expect(found.some((x) => /satti/i.test(x))).toBe(false);
  });

  it("egg curry left on dad's plates fails the meal, it is planned again, and the saved lunch has no egg curry or boiled eggs", async () => {
    // Code finds the removed dish still on dad's plate; the scorer (taking code's word) fails it; the revise fixes it.
    const model = fakeModel({ read: [read()], plan: [saturday(["Egg curry"])], revise: [saturday()], score: [scoreFound],
      reply: [{ message: "Saturday lunch: steamed rice for dad, and no egg curry or boiled eggs.", question: "" }] });
    const k = await familyB(model);
    const before = { bf: meal(k, SAT, "Breakfast"), dinner: meal(k, SAT, "Dinner") };
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(model.calls.find((c) => c.purpose === "score")!.user).toMatch(/code found: [^\n]*Egg curry/);
    expect(model.purposes()).toContain("revise");
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(revise.user).toContain("Egg curry");
    const lunch = meal(k, SAT, "Lunch")!;
    expect(onAnyPlate(lunch, /egg curry/i)).toEqual([]);
    expect(onAnyPlate(lunch, /boiled egg/i)).toEqual([]);
    expect(lunch.plates.find((p) => p.who === "father-in-law")!.dishes).toContain("Steamed rice");
    // The other meals that day, and Sunday (ordered in), stay as they were.
    expect(meal(k, SAT, "Breakfast")!.dishes).toEqual(before.bf!.dishes);
    expect(meal(k, SAT, "Dinner")!.dishes).toEqual(before.dinner!.dishes);
    expect(meal(k, "2026-12-13", "Lunch")?.dishes ?? []).toEqual([]);
  });

  it("a removal comes off the plates of the people the wish does not name, too (not kept from the meal as it was)", async () => {
    // The planner is right; the plates of self, son and husband were the ones keepUnasked brought back from the old meal.
    const model = fakeModel({ read: [read()], plan: [saturday()], score: [allPass([])], reply: [{ message: "Done.", question: "" }] });
    const k = await familyB(model);
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    const lunch = meal(k, SAT, "Lunch")!;
    expect(onAnyPlate(lunch, /egg curry/i)).toEqual([]);
    expect(onAnyPlate(lunch, /boiled egg/i)).toEqual([]);
    expect(lunch.dishes.some((d) => /egg curry|boiled egg/i.test(d))).toBe(false);
  });

  it("the check is told what was removed: never on any plate of this meal, above standing needs for this meal only", () => {
    const f = fixture();
    const household = { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars };
    const lunch = f.plans.find((m: any) => m.date === SAT && m.meal === "Lunch");
    const p = scorePrompt({ household, plan: [lunch], history: [], toScore: [lunch], changeable: [], findings: [], wants: { [`${SAT} Lunch`]: TOUCH.want }, removed: { [`${SAT} Lunch`]: TOUCH.remove } } as any);
    expect(p.user + p.system).toContain("Removed here: Egg curry, Boiled eggs");
  });
});

describe("the answer never claims what was not saved", () => {
  it("a removed dish still on a plate is a note from the rows; one taken off is not", () => {
    const after: PlannedMeal[] = [{ date: SAT, meal: "Lunch", status: "cook", dishes: [], plates: [{ who: "father-in-law", dishes: ["Steamed rice", "Egg curry"] }, { who: "self", dishes: ["Egg Satti Soru"] }] }];
    const removed = [{ meal: `${SAT} Lunch`, dish: "Egg curry" }, { meal: `${SAT} Lunch`, dish: "Boiled eggs" }];
    expect(stillOnLines(after, removed)).toEqual(["Egg curry is still on Saturday lunch: it could not be taken off this time."]);
    expect(stillOnLines([], removed)).toEqual([]);
  });

  it("egg curry stays through every revise round: the answer says so from the rows", async () => {
    const model = fakeModel({ read: [read()], plan: [saturday(["Egg curry"])], revise: [saturday(["Egg curry"])], score: [allPass([])],
      reply: [{ message: "Removed the egg curry and boiled eggs", question: "" }] });
    const k = await familyB(model);
    const r: any = await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    const message = said(r);
    expect(onAnyPlate(meal(k, SAT, "Lunch"), /egg curry/i).length).toBeGreaterThan(0);
    expect(message).not.toContain("Removed the egg curry and boiled eggs");
    const lunch = meal(k, SAT, "Lunch")!;
    expect(message).toContain(stillOnLines([lunch], [{ meal: `${SAT} Lunch`, dish: "Egg curry" }, { meal: `${SAT} Lunch`, dish: "Boiled eggs" }])[0]);
    // Code never takes a dish off a plate (owner, 10 Dec): dad's hard "No eggs" still broken stays, logged only, never said.
    expect(lunch.plates.find((p) => p.who === "father")!.dishes).toContain("Egg curry");
    expect(message).not.toContain("Took Egg curry off");
  });
});

describe("packed only where routine.where says", () => {
  it("Saturday plates the planner marks packed for self and husband are saved unpacked", async () => {
    const model = fakeModel({ read: [read({ date: SAT, meal: "Lunch", want: "no egg curry, no boiled eggs", remove: ["Egg curry", "Boiled eggs"] })],
      plan: [saturday([], ["self", "husband"])], score: [allPass([])], reply: [{ message: "Done.", question: "" }] });
    const k = await familyB(model);
    await tellAndUpdate(k, { lines: [{ text: "Saturday lunch: no egg curry and no boiled eggs for anyone", who: "Manish", relation: "husband" }] });
    expect(meal(k, SAT, "Lunch")!.plates.filter((p) => p.packed).map((p) => p.who)).toEqual([]);
  });

  it("an old row's packed Saturday plate, kept for someone the wish does not name, is saved unpacked", async () => {
    const model = fakeModel({ read: [read()], plan: [saturday()], score: [allPass([])], reply: [{ message: "Done.", question: "" }] });
    const k = await familyB(model, (f) => {
      const sat = f.plans.find((p: any) => p.date === SAT && p.meal === "Lunch");
      sat.plates = sat.plates.map((p: any) => (["self", "husband"].includes(p.who) ? { ...p, packed: true } : p));
    });
    await tellAndUpdate(k, { lines: [{ text: MANISH, who: "Manish", relation: "husband" }] });
    expect(meal(k, SAT, "Lunch")!.plates.filter((p) => p.packed).map((p) => p.who)).toEqual([]);
  });
});

describe("no failure when the removed dish is not there", () => {
  it("removing egg curry from Saturday dinner, which has none: no finding, no revise, no removal claimed", async () => {
    const dinner = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [], plates: ["self", "son", "husband", "father-in-law", "father"].map((who) => ({ who, dishes: ["Phulka", "Paneer bhurji"] })) })) });
    const model = fakeModel({ read: [read({ date: SAT, meal: "Dinner", want: "no egg curry", remove: ["Egg curry"] })], plan: [dinner], score: [allPass([])],
      reply: [{ message: "Saturday dinner is phulka and paneer bhurji.", question: "" }] });
    const k = await familyB(model);
    const r: any = await tellAndUpdate(k, { lines: [{ text: "no egg curry on saturday dinner", who: "Manish", relation: "husband" }] });
    expect(removedStill([meal(k, SAT, "Dinner")!], [{ date: SAT, meal: "Dinner", remove: ["Egg curry"] }])).toEqual([]);
    expect(model.purposes()).not.toContain("revise");
    // Saturday is shown in full (owner, 10 Dec): its lunch's own egg curry is listed; the dinner and the facts claim none.
    const message = String(r.view);
    expect(message).toContain("• Dinner: Phulka, Paneer bhurji\n");
    expect(message.slice(message.indexOf("• Dinner:"))).not.toMatch(/egg curry/i);
    expect(said(r)).not.toMatch(/still on Saturday dinner/i);
  });
});

describe("a removal for one named person stays on that plate only (fix round 1)", () => {
  it("'no boiled egg for Yash': want only, remove []: the others keep their boiled eggs", async () => {
    const planned = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [], plates: [
      { who: "self", dishes: ["Egg Satti Soru", "Egg curry", "Two boiled eggs"] }, { who: "son", dishes: ["Egg Satti Soru", "Egg curry", "Kheer"] },
      { who: "husband", dishes: ["Egg Satti Soru", "Egg curry", "Four boiled eggs"] }, { who: "father-in-law", dishes: DAD }, { who: "father", dishes: DAD }] })) });
    const model = fakeModel({ read: [read({ date: SAT, meal: "Lunch", want: "no boiled egg for Yash", remove: [] })], plan: [planned], score: [allPass([])],
      reply: [{ message: "No boiled egg for Yash on Saturday.", question: "" }] });
    const k = await familyB(model);
    await tellAndUpdate(k, { lines: [{ text: "no boiled egg for Yash on Saturday lunch", who: "Lata", relation: "self" }] });
    const lunch = meal(k, SAT, "Lunch")!;
    expect(onAnyPlate(lunch, /boiled egg/i).sort()).toEqual(["husband", "self"]);
    expect(model.purposes()).not.toContain("revise");
  });

  it("the read is told a removal for a named person goes in want only, never in remove", () => {
    expect(READ_SYSTEM).toContain("A removal for a named person goes in \"want\" only, never in \"remove\"");
  });
});

describe("the honest facts reach the Butler when nothing changed", () => {
  it("the planner gives the meal back as it was (egg curry stays, nothing changed): the family is told it is still there", async () => {
    const asIs = (req: ModelRequest) => {
      const sat = fixture().plans.find((p: any) => p.date === SAT && p.meal === "Lunch");
      return { meals: ids(req).map((id) => ({ id, status: "cook", cook: sat.cook, dishes: sat.dishes, plates: sat.plates })) };
    };
    const model = fakeModel({ read: [read({ date: SAT, meal: "Lunch", want: "no egg curry", remove: ["Egg curry"] })], plan: [asIs], revise: [asIs], score: [allPass([])],
      reply: [{ message: "Removed the egg curry.", question: "" }] });
    const k = await familyB(model);
    const r: any = await tellAndUpdate(k, { lines: [{ text: "no egg curry on saturday lunch", who: "Manish", relation: "husband" }] });
    const message = said(r);
    expect(onAnyPlate(meal(k, SAT, "Lunch"), /egg curry/i).length).toBeGreaterThan(0);
    expect(r?.body?.changed ?? r?.changed).toEqual([]);
    expect(message).toContain("Egg curry is still on Saturday lunch: it could not be taken off this time.");
    expect(message).not.toContain("Removed the egg curry.");
  });
});

describe("an ask never beats a hard need (fix round 2)", () => {
  it("the plan and the check are told hard needs still hold on that person's plate", () => {
    const f = fixture();
    const household = { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars } as any;
    const p = planPrompt({ household, today: "2026-12-08", targets: [{ date: SAT, meal: "Lunch", want: "egg curry for everyone" }], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 1 });
    const HARD = "except hard needs (allergy, diet, health, a fast), which still hold on that person's plate";
    expect(p.user).toContain(HARD);
    expect(wantText("egg curry for everyone")).toContain(HARD);
  });
});

describe("a removal is grounded in the family's words (fix round 3)", () => {
  const touch = (remove: string[]) => [{ date: SAT, meal: "Lunch", want: "x", remove }];
  it("'make egg curry for everyone' with a read remove of Steamed rice: nothing is removed", () => {
    expect(groundedRemovals(["make egg curry for everyone at saturday lunch"], touch(["Steamed rice"]))[0].remove).toEqual([]);
  });
  it("Manish's words keep Egg curry and Boiled eggs ('separate egg' is the egg)", () => {
    expect(groundedRemovals([MANISH], touch(["Egg curry", "Boiled eggs"]))[0].remove).toEqual(["Egg curry", "Boiled eggs"]);
  });
  it("count and plural variants are the same dish", () => {
    expect(groundedRemovals(["no boiled egg for anyone"], touch(["Two boiled eggs"]))[0].remove).toEqual(["Two boiled eggs"]);
  });
  it("the read is told to remove only what their words take off", () => {
    expect(READ_SYSTEM).toContain("remove only what their words take off");
  });
});

describe("round ranking: hard needs first, then removed dishes left, then the score (fix round 3)", () => {
  const household = { tree: [{ id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [] },
    { id: "appa", kind: "person", name: "Appa", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "no-eggs", text: "No eggs", meals: [], hard: true, said: { quote: "no eggs", by: null } }] },
    { id: "me", kind: "person", name: "Me", parent: "household", about: [], said: [], presence: { usuallyHome: true }, needs: [] }],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} } as any;
  const now: PlannedMeal = { date: SAT, meal: "Lunch", status: "cook", dishes: ["Rice", "Egg curry"], plates: [{ who: "appa", dishes: ["Rice", "Dal"] }, { who: "me", dishes: ["Rice", "Egg curry"] }] };
  const ids2 = (prompt: { user: string }) => [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
  const meal2 = (id: string, plates: { who: string; dishes: string[] }[]) => ({ id, status: "cook", dishes: [], plates });
  // Plan: clean for Appa but the egg curry left on my plate (0.96). Revise: egg curry gone, but onto Appa's plate (0.82).
  const clean = [{ who: "appa", dishes: ["Rice", "Dal"] }, { who: "me", dishes: ["Rice", "Egg curry"] }];
  const allergen = [{ who: "appa", dishes: ["Rice", "Egg bhurji"] }, { who: "me", dishes: ["Rice", "Dal"] }];
  const run = async () => {
    let n = 0;
    const ask = async (purpose: string, prompt: any) => ({ ok: true, json: { meals: ids2(prompt).map((id) => meal2(id, purpose === "plan" ? clean : allergen)) } }) as any;
    const scorer: Scorer = async (i) => {
      const plate = i.plan.find((m) => m.date === SAT)!.plates.find((p) => p.who === "appa")!;
      const bad = plate.dishes.includes("Egg bhurji");
      n++;
      return { ok: true, json: { meals: [{ date: SAT, meal: "Lunch", plates: [{ who: "appa", score: bad ? 2 : 10, ok: !bad, why: "" }, { who: "me", score: 10, ok: true, why: "" }] }],
        sessions: [], variety: { score: 10, ok: true, why: "", meals: [] }, needs: [{ id: "no-eggs", met: !bad, why: bad ? "egg on Appa's plate" : "kept", meals: bad ? [`${SAT} Lunch`] : [] }] } as Scores };
    };
    return planLoop(ask as any, scorer, { household, today: "2026-12-08", range: [now], targets: [{ date: SAT, meal: "Lunch", want: "no egg curry", remove: ["Egg curry"] }],
      locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
  };
  it("the round with Appa's allergen never beats the clean one, though it took the egg curry off", async () => {
    const r = await run();
    expect(r.ok).toBe(true);
    const sat = r.ok ? r.plan.find((m) => m.date === SAT)! : null;
    expect(sat!.plates.find((p) => p.who === "appa")!.dishes).toEqual(["Rice", "Dal"]);
  });
});

// Owner, 20 Dec: code finds, the scorer decides: a break code finds is a finding on that plate, never a verdict of its own.
describe("a hard no-X need is found in code (fix round 4)", () => {
  const person = (id: string, needs: object[] = []) => ({ id, kind: "person", name: id[0].toUpperCase() + id.slice(1), parent: "household", about: [], said: [], presence: { usuallyHome: true }, needs });
  const need = (id: string, text: string, hard: boolean) => ({ id, text, meals: [], hard, said: { quote: text, by: null } });
  const household = { tree: [{ id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [] },
    person("appa", [need("no-eggs", "No eggs or mushrooms for him", true)]), person("me", [need("less-egg", "No eggs", false)])],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} } as any;
  const lunch = (appa: string[], me: string[] = ["Rice"]): PlannedMeal => ({ date: SAT, meal: "Lunch", status: "cook", dishes: [...new Set([...appa, ...me])], plates: [{ who: "appa", dishes: appa }, { who: "me", dishes: me }] });

  it("Egg curry on a \"No eggs or mushrooms\" plate is a finding", () => {
    expect(hardNeedBreaks([lunch(["Steamed rice", "Egg curry"])], household)).toEqual([
      `${SAT} Lunch: Egg curry is on Appa's plate, but Appa has a hard need: "No eggs or mushrooms for him". Take it off their plate.`]);
  });
  it("Mushroom masala is a finding", () => {
    expect(hardNeedBreaks([lunch(["Roti", "Mushroom masala"])], household)).toHaveLength(1);
  });
  it("Eggplant bharta, Eggless cake and egg-free dishes are no finding", () => {
    expect(hardNeedBreaks([lunch(["Eggplant bharta", "Eggless cake", "Egg-free brownie", "Roti"])], household)).toEqual([]);
  });
  it("a soft need is no finding, and nor is another person's plate", () => {
    expect(hardNeedBreaks([lunch(["Rice", "Dal"], ["Rice", "Egg curry"])], household)).toEqual([]);
  });
  it("a group plate the person eats from counts as theirs", () => {
    const m: PlannedMeal = { date: SAT, meal: "Lunch", status: "cook", dishes: ["Rice", "Egg curry"], plates: [{ who: "household", dishes: ["Rice", "Egg curry"] }] };
    expect(hardNeedBreaks([m], household)).toHaveLength(1);
  });

  it("the break reaches the scorer as a finding on his plate; failed there, it is revised, and the clean round is kept", async () => {
    const ids2 = (prompt: { user: string }) => [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
    const purposes: string[] = [];
    const ask = async (purpose: string, prompt: any) => {
      purposes.push(purpose);
      const plates = purpose === "plan" ? [{ who: "appa", dishes: ["Steamed rice", "Egg curry"] }, { who: "me", dishes: ["Rice", "Egg curry"] }]
        : [{ who: "appa", dishes: ["Steamed rice", "Dal"] }, { who: "me", dishes: ["Rice", "Egg curry"] }];
      return { ok: true, json: { meals: ids2(prompt).map((id) => ({ id, status: "cook", dishes: [], plates })) } } as any;
    };
    const seen: string[][] = [];
    // The scorer fails a plate code found something on (its finding as the reason).
    const scorer: Scorer = async (i) => {
      const notes = (i.notes ?? []).filter((n) => n.who === "appa");
      seen.push(notes.map((n) => n.text));
      return { ok: true, json: { meals: [{ date: SAT, meal: "Lunch", plates: [{ who: "appa", score: notes.length ? 2 : 8, ok: !notes.length, why: notes.map((n) => n.text).join(" ") }, { who: "me", score: 10, ok: true, why: "" }] }],
        sessions: [], variety: { score: 10, ok: true, why: "", meals: [] }, needs: [{ id: "no-eggs", met: true, why: "kept", meals: [] }] } as Scores };
    };
    const r = await planLoop(ask as any, scorer, { household, today: "2026-12-08", range: [lunch(["Rice"], ["Rice"])], targets: [{ date: SAT, meal: "Lunch", want: "make egg curry for everyone" }],
      locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    expect(purposes).toEqual(["plan", "revise"]);
    expect(seen[0].some((f) => f.includes("the plate has Egg curry"))).toBe(true);
    expect(seen[1]).toEqual([]);
    expect(r.ok && r.plan[0].plates.find((p) => p.who === "appa")!.dishes).toEqual(["Steamed rice", "Dal"]);
  });

  // A break on a meal not asked is never planned again, and code never takes the dish off (owner, 10 Dec): it stays on Appa's
  // plate and is logged as unfixed.
  it("a break on a meal not asked is logged, never revised (the dish stays, unfixed names it); the asked meal still is (fix round 5)", async () => {
    const SUN = "2026-12-13";
    const sunday: PlannedMeal = { ...lunch(["Rice", "Egg curry"]), date: SUN };
    const ids2 = (prompt: { user: string }) => [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
    const planned: string[][] = [];
    const ask = async (purpose: string, prompt: any) => {
      planned.push(ids2(prompt));
      const plates = purpose === "plan" ? [{ who: "appa", dishes: ["Steamed rice", "Egg curry"] }, { who: "me", dishes: ["Rice", "Egg curry"] }]
        : [{ who: "appa", dishes: ["Steamed rice", "Dal"] }, { who: "me", dishes: ["Rice", "Egg curry"] }];
      return { ok: true, json: { meals: ids2(prompt).map((id) => ({ id, status: "cook", dishes: [], plates })) } } as any;
    };
    const found = (i: Parameters<Scorer>[0], m: PlannedMeal) => (i.notes ?? []).filter((n) => n.who === "appa" && n.key === `${m.date} ${m.meal}`).map((n) => n.text).join(" ");
    const scorer: Scorer = async (i) => ({ ok: true, json: { meals: i.toScore.map((m) => ({ date: m.date, meal: m.meal, plates: [{ who: "appa", score: found(i, m) ? 2 : 10, ok: !found(i, m), why: found(i, m) }, { who: "me", score: 10, ok: true, why: "" }] })),
      sessions: [], variety: { score: 10, ok: true, why: "", meals: [] }, needs: [{ id: "no-eggs", met: true, why: "kept", meals: [] }] } as Scores });
    const logs: string[] = [];
    const r = await planLoop(ask as any, scorer, { household, today: "2026-12-08", range: [lunch(["Rice"], ["Rice"]), sunday], targets: [{ date: SAT, meal: "Lunch", want: "make egg curry for everyone" }],
      locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null }, (l) => logs.push(l));
    expect(planned).toEqual([[`${SAT}|Lunch`], [`${SAT}|Lunch`]]);
    expect(r.ok && r.plan.find((m) => m.date === SUN)).toEqual(sunday);
    expect(r.ok && r.unfixed).toEqual([`2026-12-13 Lunch: Sun 13 Dec Lunch, Appa: the rule says "${household.tree.find((n: any) => n.id === "appa")!.needs[0].text}"; the plate has Egg curry.`]);
    expect(r.ok && r.plan.find((m) => m.date === SAT)!.plates.find((p) => p.who === "appa")!.dishes).toEqual(["Steamed rice", "Dal"]);
    expect(logs.filter((l) => l.includes(`${SUN} Lunch`) && l.includes("the plate has Egg curry")).length).toBeGreaterThan(0);
  });
});
